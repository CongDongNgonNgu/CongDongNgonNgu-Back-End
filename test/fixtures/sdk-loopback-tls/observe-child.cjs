'use strict';
/** Test-only TLS child custodian. Error/kill never substitutes for original close. */
exports.observeOriginalTlsChild = function observeOriginalTlsChild(child) {
  return new Promise(resolve=>{
    let closed=false,stopping=false,output='',killTimer;
    const errors=[],kill=child.kill.bind(child);
    function killOriginal(signal){try{kill(signal);}catch(error){errors.push(error);}}
    function stop(){
      if(stopping||closed)return;
      stopping=true;clearTimeout(timeout);
      killOriginal('SIGTERM');
      if(!closed){killTimer=setTimeout(()=>killOriginal('SIGKILL'),2000);killTimer.unref?.();}
    }
    function fail(error){errors.push(error);stop();}
    const timeout=setTimeout(()=>fail(Error('TLS_CHILD_HOST_WATCHDOG')),20000);timeout.unref?.();
    child.on('error',fail);
    child.once('close',code=>{
      closed=true;clearTimeout(timeout);clearTimeout(killTimer);
      resolve({code,output,errors});
    });
    for(const stream of [child.stdout,child.stderr]){
      stream.on('error',fail);
      stream.on('data',data=>{
        output+=data.toString();
        if(output.length>32768){output=output.slice(0,32768);fail(Error('TLS_CHILD_OUTPUT_LIMIT'));}
      });
    }
  });
};
